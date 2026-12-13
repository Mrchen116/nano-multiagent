/** Reap the isolated runtime and its independently grouped tool descendants. */
export async function terminateRuntimeTree(pid: number, windowsTimeoutMs = 5000): Promise<void> {
  const {execFile} = await import('node:child_process');
  const {promisify} = await import('node:util');
  const execute=promisify(execFile);
  if (process.platform === 'win32') {
    const {join} = await import('node:path');
    await execute(join(process.env.SystemRoot!, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/t', '/f'], {timeout: windowsTimeoutMs, windowsHide: true});
    return;
  }
  const signal=(target:number,kind:NodeJS.Signals)=>{
    try {process.kill(target,kind);}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
  };
  // Freeze the failed owner before collecting tools, so it cannot start more.
  signal(pid,'SIGSTOP');
  try {
    const {stdout}=await execute('ps',['-axo','pid=,ppid=,pgid='],{timeout:2000});
    const rows=stdout.trim().split('\n').map(line=>line.trim().split(/\s+/).map(Number));
    const owned=new Set([pid]);
    for(let size=-1;size!==owned.size;) {size=owned.size;for(const [child,parent] of rows)if(owned.has(parent!))owned.add(child!);}
    const groups=new Set(rows.filter(([child,,group])=>owned.has(child!)&&owned.has(group!)).map(([, ,group])=>group!));
    for(const group of groups)if(group!==pid)signal(-group,'SIGKILL');
    for(const child of owned)if(child!==pid)signal(child,'SIGKILL');
  } finally {signal(-pid,'SIGKILL');}
}
