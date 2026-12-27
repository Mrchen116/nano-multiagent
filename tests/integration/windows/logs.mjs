import {appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';

// Only retain allowlisted diagnostics. Host logs can include headers, credentials and private paths.
export function diagnostics(logs, nightly, injected = '') {
  let forbidden = 0, retries = 0, quarantined = 0;
  const errors = [], records = [];
  for (const [file, content] of logs) {
    records.push([file,content.length]);
    for (const [index,line] of content.split('\n').entries()) {
      const at = file + ':' + (index+1);
      const match = line.match(/unsupported_message_type|startup_stalled|(?:close|code)[^\d\n]{0,12}1008\b|(?:^|\D)-32004\b/i);
      if (match) errors.push([at,match[0]]);
      if (nightly && /(?:HTTP(?:\/[\d.]+)?|status(?:_?code)?|rejected)\W*400\b/i.test(line)) errors.push([at,'400']);
      if (/(?:HTTP(?:\/[\d.]+)?|status(?:_?code)?|rejected)\W*403\b/i.test(line)) {
        const expected = injected && line.includes('event_id=' + injected + ' ') &&
          /work_sync_forbidden_(retry|quarantined) status=403 code=scope_not_allowed/.test(line);
        if (expected) {
          const retry = line.includes('work_sync_forbidden_retry');
          if (retry ? quarantined || ++retries > 3 : ++quarantined > 1) errors.push([at,'late 403']);
        } else if (++forbidden > 1) errors.push([at,'repeated 403']);
      }
      // Keep actionable startup exceptions without exporting cookies, session dumps or raw requests.
      if (/\b(?:error|failed|exception|timeout|panic|ENOENT|EACCES|EPERM)\b/i.test(line)
          && !/token|cookie|authorization|bearer|password|secret|api[_-]?key|credential|nonce|ticket/i.test(line)) {
        records.push([at,line.replace(/https?:\/\/\S+|[A-Za-z0-9_.-]{28,}/g,'[redacted]').slice(0,300)]);
      }
      const event = line.match(/"(?:event|component)":"([a-z_][a-z0-9._-]{1,60})"/);
      if (event) records.push([at,event[1]]);
    }
  }
  return {records,errors};
}

export function scan(dir,nightly,injected) {
  // Never walk the checkout or extracted dependency trees under desktop.
  const files = [];
  function collect(path, descend) {
    if (!existsSync(path)) return;
    for (const file of readdirSync(path,{withFileTypes:true})) {
      if (file.isFile() && /\.log(?:\.\d+)?$/.test(file.name)) files.push(file);
      if (descend && file.isDirectory() && !file.isSymbolicLink()) collect(join(path,file.name),true);
    }
  }
  collect(dir,false);
  collect(join(dir,'desktop'),false);
  collect(join(dir,'nano'),true);
  const logs = files.map(f => [basename(f.name),readFileSync(join(f.parentPath,f.name),'utf8')]);
  const result = diagnostics(logs,nightly,injected);
  for (const file of ['gateway.log','im-server.log']) {
    if (!logs.some(([name,data]) => name === file && data.length)) result.errors.push([file,'missing']);
  }
  const out = process.env.RUNNER_TEMP;
  if (out && existsSync(out)) {
    const folder = join(out,'windows-diagnostics');
    mkdirSync(folder,{recursive:true});
    appendFileSync(join(folder,'events.jsonl'),JSON.stringify(result) + '\n');
  }
  console.log('scanned',files.length,'logs',result.errors);
  if (result.errors.length) process.exitCode = 1;
}
