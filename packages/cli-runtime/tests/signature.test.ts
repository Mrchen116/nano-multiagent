import {existsSync} from 'node:fs';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import type {AgentConfiguration} from '@nano/product-contracts';
import {CliMainRuntime} from '../src/runtime/cli-main-runtime.js';

const agent:AgentConfiguration = {agentId:'test',revision:'one',provider:'claude',mainRuntime:'claude',
  model:'claude-sonnet-4-6',mode:'global',workspace:'/unused'};
const request = {agentId:'test',revision:'one',system:'public rules',data:'private JSON'};

it('fails closed without a tool-free protocol or an eligible agent',async () => {
  for (const cfg of [{...agent,mainRuntime:'codex'},{...agent,mainRuntime:'antigravity'},
    {...agent,mainRuntime:'acp:test'},{...agent,personal:{bindingId:'b',epoch:1,ownerId:'u',conversationId:'c'}},
    {...agent,mode:'single_thread'},{...agent,revision:'two'}] as AgentConfiguration[]) {
    const rt = new CliMainRuntime({agents:[cfg]});
    await expect(rt.request('configuration.signature',request)).rejects.toThrow('Signature unavailable');
  }
});

it.skipIf(process.platform === 'win32')('isolates Claude print mode, keeps the role off argv and cleans the private home',async () => {
  const dir = await mkdtemp(join(tmpdir(),'nano-test-claude-'));
  try {
    vi.stubEnv('ANTHROPIC_API_KEY','test');
    const executable = join(dir,'claude');
    await writeFile(executable,`#!/usr/bin/env node
let data='';
process.stdin.on('data',chunk=>data+=chunk);
process.stdin.on('end',()=>console.log(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),home:process.env.HOME,data})));
`,{mode:0o700});
    const rt = new CliMainRuntime({agents:[agent],executableOverrides:{claude:executable}});
    const {text} = await rt.request('configuration.signature',request) as {text:string};
    const {args,cwd,home,data} = JSON.parse(text);
    expect(data).toBe(request.data);
    expect(args).not.toContain(request.data);
    expect(args).toEqual(['--print','--bare','--tools','','--disable-slash-commands','--no-session-persistence',
      '--strict-mcp-config','--setting-sources','','--system-prompt',request.system,'--model',agent.model]);
    expect(cwd).toContain('nano-signature-');
    expect(existsSync(home)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    await rm(dir,{recursive:true,force:true});
  }
});
