import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {nativeCliEnvironment} from './cli-environment.js';
import {spawnWindowsSafe} from './cli-process.js';
import {resolveWorkerExecutable} from './worker-executable.js';

/**
 * Run Claude Code in bare print mode without a host bridge, tools, hooks or user files.
 *
 * Args:
 *   model: Configured main model, or the CLI default.
 *   system: Public signature policy, without private content.
 *   data: Untrusted name and ROLE JSON, sent only over stdin.
 *   override: Test executable, if provided.
 * Returns:
 *   Model output prior to the Node's publication checks.
 */
export async function claudeSignature(model:string, system:string, data:string, override?:string): Promise<{text:string}> {
  const env = nativeCliEnvironment();
  const executable = override ?? await resolveWorkerExecutable('claude',env.PATH ?? '');
  // Bare mode cannot safely reuse the interactive login or user settings.
  if (!executable || !env.ANTHROPIC_API_KEY) throw new Error('Signature unavailable');
  const cwd = await mkdtemp(join(tmpdir(),'nano-signature-'));
  try {
    const args = ['--print','--bare','--tools','','--disable-slash-commands','--no-session-persistence',
      '--strict-mcp-config','--setting-sources','','--system-prompt',system];
    if (model && model !== 'claude') args.push('--model',model);
    return await new Promise<{text:string}>((resolve,reject) => {
      const child = spawnWindowsSafe(executable,args,{
        cwd, windowsHide:true, stdio:['pipe','pipe','ignore'], timeout:50_000, killSignal:'SIGKILL',
        env:{PATH:env.PATH,SystemRoot:env.SystemRoot,HOME:cwd,USERPROFILE:cwd,CLAUDE_CONFIG_DIR:cwd,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',ANTHROPIC_API_KEY:env.ANTHROPIC_API_KEY,
          ANTHROPIC_BASE_URL:env.ANTHROPIC_BASE_URL,ANTHROPIC_MODEL:env.ANTHROPIC_MODEL},
      });
      let text = '';
      child.stdout!.setEncoding('utf8').on('data',(part:string) => {
        text += part;
        if (text.length > 4096) child.kill('SIGKILL');
      });
      child.on('error',reject);
      child.on('close',code => code === 0 ? resolve({text}) : reject(new Error('Signature unavailable')));
      child.stdin!.on('error',reject).end(data);
    });
  } finally {
    await rm(cwd,{recursive:true,force:true});
  }
}
