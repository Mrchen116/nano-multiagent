import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { submitOwnerText } from './helpers/native-session.js';

it('uses native text file permissions and runs the platform shell without a description', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-file-tools-');
  const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
  const output = join(home, 'result.txt');
  await installTestPlugin('file-tools', 'fixture.mjs', `
    export const name='file-tools'; export const inject=['llm'];
    export function apply(ctx) {
      let index = 0;
      const actions = [['write',{file_path:${JSON.stringify(output)},content:'CREWDEN_FILE'}],
        ['${shell}',{command:'echo CREWDEN_SHELL'}]];
      ctx.on('llm/stream',async function* () {
        const call = actions[index++];
        if (call) {
          yield {type:'block-end', index:0, block:{type:'tool-call', id:'file-'+index, name:call[0], arguments:JSON.stringify(call[1])}};
          yield {type:'finish',reason:{kind:'tool-calls'}};
        } else {
          yield {type:'block-end', index:0, block:{type:'text',text:'done'}};
          yield {type:'finish',reason:{kind:'stop'}};
        }
      });
    }
  `);
  const client = startClient({});
  try {
    registerNoopTaskHosts(client);
    const agent = {agentId:'a', revision:'1', workspace:home, provider:'deepseek-official', model:'deepseek-flash',
      toolAllowlist:['write',shell], approval:{dangerouslySkipPermissions:true}};
    const binding = {sessionId:'native-file', agentId:'a', revision:'1', ownerId:'owner', cwd:home};
    await client.rpc.request('initialize', {protocol:1, agents:[agent], bindings:[]});
    await client.rpc.request('session.ensure', binding);
    await submitOwnerText(client, binding.sessionId, 'file', 'Use the workspace tools.');
    await expect.poll(async () => (await client.rpc.request('session.lookup', {sessionId:binding.sessionId, inputId:'file'}) as any)
      .terminal?.kind, {timeout:15000}).toBe('completed');
    const observation = await client.rpc.request('session.observe', {sessionId:binding.sessionId}) as any;
    const results = observation.events.filter((e:any) => e.type === 'tool/result' && typeof e.surfaceOp !== 'object').map((e:any) => e.data.message);
    expect(results.map((m:any) => m.isError), JSON.stringify(results)).toEqual([false,false]);
    expect(JSON.stringify(results[1].content)).toContain('CREWDEN_SHELL');
    expect(await readFile(output,'utf8')).toBe('CREWDEN_FILE');
    if (process.platform !== 'win32') expect((await stat(output)).mode & 0o777).toBe(0o644);
  } finally {
    await removeHome(client, 'shutdown');
  }
}, 30000);
