// Manual native input, automated recipient-side verification. See frontend-experience.md.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createServer } from '../../im-server/lib/server.js';

const [binary, mainFile, threadFile] = process.argv.slice(2);
assert(threadFile, 'Usage: node apps/desktop/tests/file-journey.mjs <desktop executable> <main file> <thread file>');
for (const file of [binary, mainFile, threadFile]) await access(file);
assert.notEqual(basename(mainFile), basename(threadFile), 'Use different test file names for each pane.');
const root = await mkdtemp(join(tmpdir(), 'crewden-file-journey-'));
let app, host, closed;
const ui = createInterface({ input: process.stdin, output: process.stdout });
const stop = new AbortController();
process.once('SIGINT', () => stop.abort());
ui.on('SIGINT', () => stop.abort());
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

try {
  app = await createServer({
    publicUrl: 'http://127.0.0.1', dbPath: join(root, 'im.sqlite'), uploadDir: join(root, 'files'), jwtSecret: randomUUID(),
  });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  async function post(path, payload, actor) {
    const response = await app.inject({ method: 'POST', url: '/im/v1/' + path, payload,
      headers: actor ? { authorization: 'Bearer ' + actor.access_token } : {} });
    assert(response.statusCode < 300, path + ': ' + response.statusCode);
    return response.json();
  }

  const password = 'demo-files-1008';
  const sender = await post('auth/setup', { username:'filetest', display_name:'文件测试', password });
  const invite = await post('company/invites', {}, sender);
  const receiver = await post('auth/register', {
    username:'receiver', password:randomUUID(), display_name:'收件人', invite_code:invite.code,
  });
  const chat = await post('conversations', { title:'文件验收', type:'direct',
    participants:[{ type:'user', id:receiver.user.id }] }, sender);
  await post('conversations/' + chat.id + '/messages', {
    sender:{ type:'user', id:receiver.user.id }, content:'请打开这条消息的话题并发送第二个文件。',
  }, receiver);
  const messageRows = app.im.db.prepare(
    'SELECT id,thread_root_id,attachments_json FROM messages WHERE conversation_id=? ORDER BY created_at',
  );
  const first = messageRows.get(chat.id);
  host = spawn(resolve(binary), ['--isolated-root', join(root, 'desktop-test'), '--im-origin', origin],
    { stdio:'ignore', env: { ...process.env, IM_OFFICIAL_RELEASE_FALLBACK:'0' } });
  host.once('error', () => stop.abort());
  closed = new Promise(done => host.once('close', () => { stop.abort(); done(); }));
  console.log('本次隔离桌面 PID', host.pid, '登录 filetest /', password, '选择直接聊天，再打开收件人。');
  console.log('用本机文件管理器向主区发送', basename(mainFile), '，向第一条消息的话题发送', basename(threadFile));
  await ui.question('确认每个目标仅出现一份待发附件且已发送后，按回车核验收件；Ctrl+C 结束。', {signal:stop.signal});
  const rows = messageRows.all(chat.id).filter(row => row.id !== first.id);
  assert.equal(rows.length, 2, 'Expected exactly two new messages');
  for (const [label, file, parent] of [['main', mainFile, null], ['thread', threadFile, first.id]]) {
    const row = rows.find(item => item.thread_root_id === parent);
    assert(row, 'Missing message in ' + label);
    const attachments = JSON.parse(row.attachments_json);
    assert.equal(attachments.length, 1, 'Unexpected attachment count in ' + label);
    const [{url, file_name}] = attachments;
    assert.equal(file_name, basename(file));
    assert.match(url, /^\/im\/v1\/conversations\/[\w-]+\/(?:attachments|images)\/[\w-]+$/);
    const response = await fetch(origin + url, {
      headers:{ authorization:'Bearer ' + receiver.access_token }, redirect:'error',
    });
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    const digest = hash(bytes);
    assert.equal(digest, hash(await readFile(file)));
    console.log(label, file_name, 'count=1 bytes=' + bytes.byteLength, 'sha256=' + digest);
  }
} finally {
  ui.close();
  if (host?.pid && host.exitCode === null) {
    spawnSync(resolve(binary), ['--isolated-root', join(root, 'desktop-test'), '--stop'], {timeout:15000});
    const timeout = setTimeout(() => host.kill(), 8000);
    await closed;
    clearTimeout(timeout);
  }
  await app?.close();
  await rm(root, {recursive:true,force:true,maxRetries:3});
}
