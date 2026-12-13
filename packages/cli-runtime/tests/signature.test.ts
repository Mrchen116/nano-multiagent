import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {AgentConfiguration, ExternalCliMainRuntime} from '@nano/product-contracts';
import {CliMainRuntime} from '../src/runtime/cli-main-runtime.js';

const agent:AgentConfiguration = {agentId:'test',revision:'one',provider:'claude',mainRuntime:'claude',
  model:'selected-model',mode:'global',workspace:'/unused'};
const request = {agentId:'test',revision:'one',system:'public rules',data:'private JSON'};

it('requires the current ordinary Global agent and an installed main engine',async () => {
  for (const cfg of [{...agent,mainRuntime:'dsh'}, {...agent,mainRuntime:'acp:missing'},
    {...agent,personal:{bindingId:'b',epoch:1,ownerId:'u',conversationId:'c'}},
    {...agent,mode:'single_thread'},{...agent,revision:'two'}] as AgentConfiguration[]) {
    const rt = new CliMainRuntime({agents:[cfg]});
    await expect(rt.request('configuration.signature',request)).rejects.toThrow('Signature unavailable');
  }
});

describe.skipIf(process.platform === 'win32')('single-use CLI signature processes',()=>{
  let dir:string;
  beforeEach(async()=>{
    dir=await mkdtemp(join(tmpdir(),'nano-test-signature-'));
    vi.stubEnv('CODEX_HOME',dir);
    vi.stubEnv('ANTHROPIC_API_KEY',undefined);
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN','test-login');
    vi.stubEnv('NANO_USER_SIGNATURE','original');
    vi.stubEnv('DSH_USER_SIGNATURE','original');
    vi.stubEnv('BROWSER','user-browser');
    vi.stubEnv('CLAUDECODE','user');
    vi.stubEnv('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC','0');
    await writeFile(join(dir,'auth.json'),'test-login');
    await writeFile(join(dir,'AGENTS.md'),'hidden');
  });
  afterEach(async()=>{
    vi.unstubAllEnvs();
    await rm(dir,{recursive:true,force:true});
  });

  async function run(runtime:ExternalCliMainRuntime, scenario='ok'){
    const command=join(dir,'fake');
    await writeFile(command,`#!/usr/bin/env node
const log=value=>require('fs').appendFileSync(__dirname+'/log',JSON.stringify(value)+'\\n')
const send=value=>console.log(JSON.stringify(value))
const scenario=${JSON.stringify(scenario)}
const env=process.env
const engine=${JSON.stringify(runtime)}
log({args:process.argv.slice(2),cwd:process.cwd(),native:env.NANO_USER_SIGNATURE==='original'&&env.DSH_USER_SIGNATURE==='original'&&env.BROWSER==='user-browser',
  claudeSettings:env.CLAUDECODE==='user'&&env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC==='0'&&env.CLAUDE_CODE_DISABLE_AUTO_MEMORY==='1',configured:env.ACP_SETTING,
  ...(engine==='claude'?{oauth:env.CLAUDE_CODE_OAUTH_TOKEN,key:env.ANTHROPIC_API_KEY}:{}),
  ...(engine==='codex'?{login:require('fs').readFileSync(env.CODEX_HOME+'/auth.json','utf8'),
    instructions:require('fs').existsSync(env.CODEX_HOME+'/AGENTS.md')}: {})})
if(engine==='claude'||engine==='codex'){
  let data=''
  process.stdin.on('data',chunk=>data+=chunk)
  process.stdin.on('end',()=>{
    log({data})
    if(engine==='claude'){
      if(scenario==='tool')send({type:'assistant',message:{content:[{type:'tool_use'}]}})
      send({type:'result',subtype:'success',result:'Atlas'})
    }else{
      if(scenario==='tool')send({type:'item.started',item:{type:'command_execution'}})
      send({type:'item.completed',item:{type:'agent_message',text:'Atlas'}})
      if(scenario!=='partial')send({type:'turn.completed'})
    }
  })
}else{
  require('readline').createInterface({input:process.stdin}).on('line',line=>{
    const msg=JSON.parse(line)
    log(msg)
    const {id,method}=msg
    if(!method)return
    const sessionId='new'
    const update=(sessionUpdate,text,session=sessionId)=>send({method:'session/update',params:{sessionId:session,update:{sessionUpdate,content:{type:'text',text}}}})
    if(method==='session/prompt'){
      update('agent_message_chunk','private','other')
      update('agent_thought_chunk','private')
      if(scenario==='permission')send({method:'session/request_permission',id:50,params:{sessionId,options:[{kind:'allow_once'}]}})
      if(scenario==='tool')update('tool_call','read')
      update('agent_message_chunk','Atlas')
    }
    send({id,result:{sessionId,stopReason:scenario==='partial'?'cancelled':'end_turn',configOptions:[{category:'model',id:'model-id'}]}})
  })
}
`,{mode:0o700});
    const rt = new CliMainRuntime({agents:[{...agent,mainRuntime:runtime}],executableOverrides:{claude:command,codex:command,antigravity:command},
      acpWorkers:[{id:'acp:local',display_name:'Local',command,args:['local'],mode:'auto',env:{ACP_SETTING:'yes'}}]});
    return rt.request('configuration.signature',request);
  }

  it.each(['claude','codex','antigravity','acp:local'] as const)('isolates %s, uses its model and removes the temporary directory',async runtime=>{
    expect(await run(runtime)).toEqual({text:'Atlas'});
    const [launch,...frames]=(await readFile(join(dir,'log'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    expect(launch.cwd).toContain('nano-signature-');
    expect(existsSync(launch.cwd)).toBe(false);
    expect(launch.native).toBe(true);
    expect(launch.args).not.toContain(request.data);
    if(runtime==='claude'){
      expect(launch.oauth).toBe('test-login');
      expect(launch.claudeSettings).toBe(true);
      expect(launch).not.toHaveProperty('key');
      expect(launch.args).toEqual(expect.arrayContaining(['--safe-mode','--tools','','--strict-mcp-config','dontAsk','--no-session-persistence',agent.model]));
      expect(launch.args).not.toContain('--bare');
      expect(frames[0].data).toBe(request.data);
    }else if(runtime==='codex'){
      expect(launch).toMatchObject({login:'test-login',instructions:false});
      expect(launch.args).toEqual(expect.arrayContaining(['--ephemeral','--ignore-user-config','read-only','shell_tool','memories',agent.model]));
      expect(frames[0].data).toBe(request.data);
      expect(launch.args).toContain('tools.experimental_request_user_input.enabled=false');
    }else{
      if(runtime==='antigravity')expect(launch.args).toEqual(['acp','--process-per-session','--include-default-customizations=false','--sandbox']);
      else expect(launch).toMatchObject({configured:'yes',args:['local']});
      expect(frames.map(f=>f.method)).toEqual(['initialize','session/new','session/set_config_option','session/prompt']);
      expect(frames[0].params.clientCapabilities).toEqual({fs:{readTextFile:false,writeTextFile:false},terminal:false});
      expect(frames[1].params).toEqual({cwd:expect.stringContaining('nano-signature-'),mcpServers:[]});
      expect(frames[2].params).toMatchObject({configId:'model-id',value:agent.model});
      expect(frames[3].params.prompt).toEqual([{type:'text',text:request.system+'\n\n'+request.data}]);
    }
  });

  it.each([['codex','tool'],['claude','tool'],['codex','partial'],['antigravity','tool'],
    ['acp:local','permission'],['acp:local','partial']] as const)('rejects %s %s even with a plausible answer',async(runtime,scenario)=>{
    await expect(run(runtime,scenario)).rejects.toThrow('Signature unavailable');
  });
});
